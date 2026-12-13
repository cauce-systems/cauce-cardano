import { useEffect, useState } from "react";

export const ROUTES = ["#/", "#/pool", "#/providers", "#/stores", "#/network", "#/points", "#/design"] as const;
export type Route = (typeof ROUTES)[number];

// Hash routing: enough for a handful of screens, and works from any static
// host. Anything unknown is the overview, so the menu always shows where
// you are.
export function normalizeRoute(hash: string): Route {
  return (ROUTES as readonly string[]).includes(hash) ? (hash as Route) : "#/";
}

export function useRoute(): Route {
  const read = () => normalizeRoute(window.location.hash);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
