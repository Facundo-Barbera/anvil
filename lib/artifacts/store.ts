export interface StoredFile {
  key: string;
  type: string;
  size: number;
  sha256: string;
}

export interface Upload {
  url: string;
  method: "PUT" | "POST";
  headers: Record<string, string>;
}

export interface Download {
  key: string;
  name: string;
  type: string;
  disposition: "inline" | "attachment";
  seconds: number;
}

export interface ArtifactStore {
  createUpload(file: StoredFile): Promise<Upload>;
  sizeOf(key: string): Promise<number | null>;
  createDownload(download: Download): Promise<string>;
}
