// What the stack made for dev servers on Fargate. It costs nothing while no server runs.
interface Settings {
  cluster: string;
  // Of the containers.
  repository: string;
  repositoryUri: string;
  securityGroup: string;
  // Pulls the container and writes the log. The program in the container has no role.
  executionRole: string;
  // With it ECS makes and attaches the disk.
  diskRole: string;
  logGroup: string;
  // Sends the requests of every address to the task that runs now, which it finds in the store.
  router: string;
  store: string;
  // Where nothing goes, because the router names another origin or answers itself. CloudFront wants one.
  origin: string;
}

export const settings = JSON.parse(process.env.SERVERS ?? "{}") as Settings;
