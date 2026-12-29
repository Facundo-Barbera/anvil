export function redactor(secrets: string[]) {
  return (text: string) =>
    secrets
      .reduce((clean, secret) => clean.replaceAll(secret, "[redacted]"), text)
      .replace(/sk-ant-[\w-]{8,}/g, "[redacted]");
}
