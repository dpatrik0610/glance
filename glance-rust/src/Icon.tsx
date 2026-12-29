const paths = {
  monitor: "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M12 18v3m-5 0h10M5 11h4l2-4 3 8 2-4h3",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2",
  copy: "M8 8h12v13H8zM4 16V3h12",
  refresh: "M20 11a8 8 0 0 0-14-5L3 9m0-5v5h5m-4 4a8 8 0 0 0 14 5l3-3m0 5v-5h-5",
  startup: "M12 3v8m-5.8-5.5a8.5 8.5 0 1 0 11.6 0",
  settings: "M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  sidebar: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M9 3v18",
  check: "m4 12 5 5L20 6",
  cpu: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  memory: "M2 6h20v11H2zM5 10v3m4-3v3m6-3v3m4-3v3M5 17v2m4-2v2m6-2v2m4-2v2",
  temperature: "M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0Zm3-5v7m0 1v1",
  network: "M3 4h13v9H3zM6 17h7m-3-4v4m9-7h3v10h-6v-4h3z",
  disk: "M3 7h18v10H3zM6 13h8m3 0h1",
  clean: "m14 4 6 6-7 7H6l-3-3L14 4Zm-5 5 7 6M6 20h15",
  trash: "M4 7h16m-14 0 1 14h10l1-14M9 7V4h6v3m-5 3v7m4-7v7",
  processes: "M4 5h16M4 12h16M4 19h16M4 5h3m-3 7h3m-3 7h3",
  inspect: "M13 21H5V3h14v8M8 7h8m-8 4h3m-3 4h2m11 7-3-3m1-3a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  chevron: "m9 6 6 6-6 6",
  palette: "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 2-2c0-1-1-1.4-1-2.5a2 2 0 0 1 2-2h1.5A3.5 3.5 0 0 0 21 11c0-4.4-4-8-9-8zM7 11h.01M10 7h.01M15 7h.01M18 10h.01",
  code: "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18",
  terminal: "M3 5h18v14H3zM6 9l3 3-3 3m6 0h5",
  plus: "M12 5v14M5 12h14",
  folder: "M3 6h7l2 2h9v10H3z",
  menu: "M4 6h16M4 12h16M4 18h16",
  search: "M20 20l-4-4M18 11a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  minimize: "M4 12h16",
  maximize: "M5 5h14v14H5z",
  restore: "M8 5h11v11m-14-8h11v11H5z",
  close: "m6 6 12 12M18 6 6 18",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7">
      <path d={paths[name]} />
    </svg>
  );
}
