import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

// React Router navigates without the browser's scroll to `#id`. Once `ready`
// (the content above the target has rendered), bring the element the URL hash
// names into view: once per navigation, so a link to the current page's hash
// scrolls again but a reload of the page's data does not.
export function useScrollToHash(ready: boolean): void {
  const { hash, key } = useLocation();
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !hash || scrolledFor.current === key) return;
    const target = document.getElementById(hash.slice(1));
    if (!target) return;
    scrolledFor.current = key;
    target.scrollIntoView({ block: "start" });
  }, [ready, hash, key]);
}
