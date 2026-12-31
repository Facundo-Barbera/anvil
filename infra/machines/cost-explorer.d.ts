// The runtime of the function brings this client, as it brings the others. It is loaded only once a day, so it is not
// installed here, and these are the parts of it that are used.
declare module "@aws-sdk/client-cost-explorer" {
  export type Expression = {
    And?: Expression[];
    Not?: Expression;
    Dimensions?: { Key: string; Values: string[] };
    Tags?: { Key: string; Values: string[] };
  };
  type Question = {
    TimePeriod: { Start: string; End: string };
    Granularity: "MONTHLY";
    Metrics: string[];
    Filter: Expression;
    GroupBy: { Type: "DIMENSION"; Key: string }[];
    NextPageToken?: string;
  };
  type Answer = {
    ResultsByTime?: {
      TimePeriod?: { Start?: string };
      Groups?: { Keys?: string[]; Metrics?: Record<string, { Amount?: string }> }[];
    }[];
    NextPageToken?: string;
  };
  export class CostExplorer {
    constructor(options: { region: string });
    getCostAndUsage(question: Question): Promise<Answer>;
  }
}
