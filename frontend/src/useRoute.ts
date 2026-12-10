import { useEffect, useState } from "react";

// Hash routing: enough for a handful of screens, and works from any static host.
export function useRoute(): string {
  const read = () => window.location.hash || "#/";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
