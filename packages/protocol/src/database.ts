// What the function of AWS answers that asks the database for the backend.
export type DatabaseReply = { rows: unknown[] } | { error: { code?: string; message: string; detail?: string } };
