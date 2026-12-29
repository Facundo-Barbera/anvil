export interface EvidenceImage {
  artifactId: string;
  name: string;
}

export interface EvidenceRenderer {
  render(images: EvidenceImage[]): string;
}

const escapeMarkdown = (text: string) =>
  text.replace(/\s+/g, " ").replace(/[\\`*_{}[\]()<>#+!|~@&-]/g, (character) => `&#${character.charCodeAt(0)};`);

export function signedInLinks(appUrl: string): EvidenceRenderer {
  return {
    render: (images) =>
      images
        .map(({ artifactId, name }) => {
          const url = new URL(`/artifacts/${encodeURIComponent(artifactId)}`, appUrl);
          return `- [${escapeMarkdown(name)}](${url})`;
        })
        .join("\n"),
  };
}
