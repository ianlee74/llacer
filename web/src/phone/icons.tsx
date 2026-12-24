const icon = { viewBox: "0 0 16 16", "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const make = (d: React.ReactNode, size = 20) => () => <svg {...icon} width={size} height={size}>{d}</svg>;

export const TodayIcon = make(<><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></>, 22);
export const ChatIcon = make(<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />, 22);
export const PeopleIcon = make(<><circle cx="6" cy="6" r="2.3" /><path d="M2 13c.4-2.4 2-3.5 4-3.500s3.6 1.1 4 3.500M11 4.200a2 2 0 0 1 0 3.800M12 10c1.2.5 1.8 1.5 2 3" /></>, 22);
export const HealthIcon = make(<path d="M2 8.500h3l1.5-4 3 7 1.5-3h3" />, 22);
export const MoreIcon = make(<><circle cx="3.5" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="12.5" cy="8" r="1" /></>, 22);
export const SearchIcon = make(<><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></>);
export const BackIcon = make(<path d="M10 3 5 8l5 5" />);
export const NextIcon = make(<path d="m6 3 5 5-5 5" />);
