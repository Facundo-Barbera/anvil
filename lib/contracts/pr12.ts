export interface ArtifactRecord {
  id: string;
  threadId: string;
  key: string;
  name: string;
  type: string;
  size: number;
  sha256: string;
}

export interface ArtifactIndex {
  add(record: ArtifactRecord): Promise<void>;
  find(id: string): Promise<(ArtifactRecord & { stored: boolean }) | null>;
  markStored(id: string): Promise<void>;
  stored(
    threadId: string,
    options: { type?: string; after?: string; limit: number },
  ): Promise<ArtifactRecord[]>;
}
