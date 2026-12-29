const paths = {
  key: "M8 3.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9zM11.200 11.200 20 20M16 16l2.500-2.500",
  mail: "M3 5.500h18v13H3zM3.500 6l8.500 7 8.500-7",
  check: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.200l2.800 2.800L16 9.500",
  alert: "M12 3.500 21.500 20h-19zM12 10v4.500M12 17.200v.1",
  leave: "M10 4H4v16h6M9 12h11M16 8l4 4-4 4",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
