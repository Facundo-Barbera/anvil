export const icons = {
  bot: '<rect x="4" y="8" width="16" height="11" rx="2"/><path d="M12 8V4M9 4h6M9 13v2M15 13v2M2 12v4M22 12v4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-5 3.5-7 8-7s8 2 8 7"/>',
  web: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M6 6.5h.01M9 6.5h.01"/>',
  plug: '<path d="M8 3v5M16 3v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4"/>',
  core: '<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.4 11 16.6 7M7.4 13l9.2 4"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="2.8"/><path d="M4 5.5v13c0 1.6 3.6 2.8 8 2.8s8-1.2 8-2.8v-13M4 12c0 1.6 3.6 2.8 8 2.8s8-1.2 8-2.8"/>',
  ec2: '<rect x="6" y="6" width="12" height="12"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 6V2.5M15 6V2.5M9 21.5V18M15 21.5V18M6 9H2.5M6 15H2.5M21.5 9H18M21.5 15H18"/>',
  lambda: '<rect x="3" y="3" width="18" height="18"/><path d="M8 7h2.5l5 10H18M11.8 10.5 8 17"/>',
  s3: '<ellipse cx="12" cy="6" rx="8.5" ry="2.8"/><path d="M3.5 6 6 19.5c.3 1.2 2.8 2 6 2s5.7-.8 6-2L20.5 6M4.7 12.5c2 1.3 12.6 1.3 14.6 0"/>',
  sts: '<circle cx="8" cy="8" r="4.5"/><path d="M11.2 11.2 20 20M16 16l2.5-2.5M18.5 18.5l2-2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l4 2.5"/>',
  vpc: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-8.950A6 6 0 0 1 18 8.8a4.9 4.9 0 0 1-.5 9.7z"/>',
  git: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 7.5v9M18 10.5c0 4-6 3-11 6.5"/>',
  sqs: '<rect x="2.5" y="7" width="5" height="10"/><rect x="9.5" y="7" width="5" height="10"/><rect x="16.5" y="7" width="5" height="10"/><path d="M4 3.5h16M17.5 1.5l2.5 2-2.5 2"/>',
  rds: '<ellipse cx="12" cy="7" rx="6" ry="2.3"/><path d="M6 7v10c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3V7M2 2l3 3M22 2l-3 3M2 22l3-3M22 22l-3-3"/>',
  apigw: '<path d="M9 4 4 6v12l5 2zM15 4l5 2v12l-5 2zM9 12h6"/>',
  budget: '<path d="M3 17a9 9 0 0 1 18 0M12 17l4.5-6M3 20.5h18"/>',
  cdk: '<path d="m12 3 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
} as const;

export type IconName = keyof typeof icons;

export const iconNames = Object.keys(icons) as [IconName, ...IconName[]];
