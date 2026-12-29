export interface RepositoryWorkspace {
  base: string;
  clone(directory: string, base: string): Promise<void>;
}
