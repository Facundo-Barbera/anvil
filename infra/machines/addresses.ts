import "@aws-sdk/signature-v4a";
import {
  CloudFrontClient,
  CreateDistributionWithTagsCommand,
  paginateListDistributions,
  type DistributionSummary,
} from "@aws-sdk/client-cloudfront";
import {
  CloudFrontKeyValueStoreClient,
  ConflictException,
  DeleteKeyCommand,
  DescribeKeyValueStoreCommand,
  paginateListKeys,
  PutKeyCommand,
  ResourceNotFoundException,
} from "@aws-sdk/client-cloudfront-keyvaluestore";
import { machineTags, type ServerAddress } from "@anvil/protocol";
import { settings } from "./settings";

const cloudFront = new CloudFrontClient();
const store = new CloudFrontKeyValueStoreClient();

// Policies of AWS: nothing is kept, and everything of a request goes on, which WebSockets need.
const CACHING_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
const ALL_VIEWER = "216adef6-5c7f-47e4-b989-5492eafa07d3";
const METHODS = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"] as const;
const TRIES = 3;

const commentOf = (project: string) => `anvil dev server ${project}`;

const addressOf = ({ DomainName, Status }: Pick<DistributionSummary, "DomainName" | "Status">): ServerAddress => ({
  address: `https://${DomainName}`,
  address_ready: Status === "Deployed",
});

async function distributions() {
  const found = new Map<string, DistributionSummary>();
  for await (const { DistributionList } of paginateListDistributions({ client: cloudFront }, {})) {
    for (const item of DistributionList?.Items ?? []) if (item.Comment) found.set(item.Comment, item);
  }
  return (project: string) => found.get(commentOf(project));
}

export async function readAddresses() {
  const find = await distributions();
  return (project: string): Partial<ServerAddress> => {
    const found = find(project);
    return found ? addressOf(found) : {};
  };
}

// A project keeps its address. It costs nothing while nobody uses it.
export async function addressFor(project: string, owner: string): Promise<ServerAddress> {
  const known = (await distributions())(project);
  if (known) return addressOf(known);
  const { Distribution } = await cloudFront.send(
    new CreateDistributionWithTagsCommand({
      DistributionConfigWithTags: {
        DistributionConfig: {
          CallerReference: commentOf(project),
          Comment: commentOf(project),
          Enabled: true,
          HttpVersion: "http2and3",
          PriceClass: "PriceClass_100",
          Origins: {
            Quantity: 1,
            Items: [
              {
                Id: "none",
                DomainName: settings.origin,
                CustomOriginConfig: { HTTPPort: 80, HTTPSPort: 443, OriginProtocolPolicy: "http-only", OriginReadTimeout: 60, OriginKeepaliveTimeout: 60 },
              },
            ],
          },
          DefaultCacheBehavior: {
            TargetOriginId: "none",
            ViewerProtocolPolicy: "redirect-to-https",
            CachePolicyId: CACHING_DISABLED,
            OriginRequestPolicyId: ALL_VIEWER,
            AllowedMethods: { Quantity: METHODS.length, Items: [...METHODS] },
            FunctionAssociations: { Quantity: 1, Items: [{ EventType: "viewer-request", FunctionARN: settings.router }] },
          },
        },
        Tags: {
          Items: [
            { Key: machineTags.managed, Value: "true" },
            { Key: machineTags.server, Value: project },
            { Key: machineTags.owner, Value: owner },
          ],
        },
      },
    }),
  );
  return addressOf(Distribution!);
}

// Every change of the store names the version that it changes.
async function change(send: (version: string) => Promise<unknown>) {
  for (let tries = 1; ; tries++) {
    const { ETag } = await store.send(new DescribeKeyValueStoreCommand({ KvsARN: settings.store }));
    try {
      return await send(ETag!);
    } catch (error) {
      if (!(error instanceof ConflictException) || tries === TRIES) throw error;
    }
  }
}

export async function pointAddress(project: string, host: string) {
  const id = (await distributions())(project)?.Id;
  if (!id) throw new Error("The project has no address");
  await change((IfMatch) => store.send(new PutKeyCommand({ KvsARN: settings.store, Key: id, Value: host, IfMatch })));
}

const remove = (id: string) =>
  change((IfMatch) => store.send(new DeleteKeyCommand({ KvsARN: settings.store, Key: id, IfMatch }))).catch((error: unknown) => {
    if (!(error instanceof ResourceNotFoundException)) throw error;
  });

// AWS gives the public address of a task that ended to somebody else, so nothing may be sent there any more.
export async function forgetAddress(project: string) {
  const id = (await distributions())(project)?.Id;
  if (id) await remove(id);
}

export async function keepOnlyAddresses(projects: string[]) {
  const find = await distributions();
  const kept = new Set(projects.map((project) => find(project)?.Id));
  for await (const { Items = [] } of paginateListKeys({ client: store }, { KvsARN: settings.store })) {
    for (const { Key } of Items) if (Key && !kept.has(Key)) await remove(Key);
  }
}
