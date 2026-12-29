const paths = {
  key: "M8 3.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9zM11.200 11.200 20 20M16 16l2.500-2.500",
  mail: "M3 5.500h18v13H3zM3.500 6l8.500 7 8.500-7",
  check: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.200l2.800 2.800L16 9.500",
  alert: "M12 3.500 21.500 20h-19zM12 10v4.500M12 17.200v.1",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.500M12 7.500v.1",
  leave: "M10 4H4v16h6M9 12h11M16 8l4 4-4 4",
  home: "M3.500 11 12 4l8.500 7M6 9.500V20h12V9.500M10 20v-6h4v6",
  threads: "M4 5h16v11H11l-5 4v-4H4zM8 9h8M8 12h5",
  bot: "M4 8h16v11H4zM12 8V4M9 4h6M9 12.500v2M15 12.500v2",
  settings: "M4 7h9M17 7h3M15 5v4M4 12h3M11 12h9M9 10v4M4 17h9M17 17h3M15 15v4",
  back: "M20 12H4M10 6l-6 6 6 6",
  forward: "M4 12h16M14 6l6 6-6 6",
  open: "M9 5l7 7-7 7",
  plus: "M12 5v14M5 12h14",
  remove: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  retry: "M20 12a8 8 0 1 1-2.500-5.800M20 3v5h-5",
  edit: "M4 20l1-4.500L16.500 4 20 7.500 8.500 19zM14 6.500 17.500 10",
  send: "M4 11.500 20 4l-5 16-3.500-6.500zM11.500 13.500 20 4",
  queued: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.500 2",
  running: "M7 4.500 19 12 7 19.500z",
  waiting: "M8.500 5v14M15.500 5v14",
  failed: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6",
  stopped: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.700 5.700l12.600 12.600",
};

export type IconName = keyof typeof paths;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
