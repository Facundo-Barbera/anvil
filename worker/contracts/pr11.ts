export interface RepositoryGrant {
  cloneUrl: string;
  token: string;
  expiresAt: string;
  access: "read" | "write";
}
