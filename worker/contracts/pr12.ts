export interface NewArtifact {
  name: string;
  type: string;
  size: number;
  sha256: string;
}

export interface ArtifactUpload {
  url: string;
  method: "PUT" | "POST";
  headers: Record<string, string>;
}

export interface ArtifactApi {
  reserve(artifact: NewArtifact): Promise<{ id: string; upload: ArtifactUpload }>;
  complete(id: string): Promise<void>;
}

export interface ToolContext {
  agent: { uid: number; gid: number; home: string; workspace: string };
  artifacts: ArtifactApi;
  signal: AbortSignal;
  redact(text: string): string;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface WorkerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: unknown): Promise<{ content: ToolContent[]; isError: boolean }>;
}
