"use client";

import { useEffect } from "react";
import { secondary } from "@/app/ui/style";

export function PrintButton() {
  // An inspector's copy must hold everything, so folded parts open for the print.
  useEffect(() => {
    let opened: HTMLDetailsElement[] = [];
    const open = () => {
      opened = [...document.querySelectorAll<HTMLDetailsElement>("details:not([open])")];
      for (const d of opened) d.open = true;
    };
    const close = () => {
      for (const d of opened) d.open = false;
      opened = [];
    };
    window.addEventListener("beforeprint", open);
    window.addEventListener("afterprint", close);
    return () => {
      window.removeEventListener("beforeprint", open);
      window.removeEventListener("afterprint", close);
    };
  }, []);
  return (
    <button type="button" onClick={() => window.print()} className={`${secondary} self-start print:hidden`}>
      Print or save as PDF
    </button>
  );
}
