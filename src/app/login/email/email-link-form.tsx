"use client";

import { useActionState } from "react";
import { signInFromEmail } from "@/app/login/actions";
import { primary } from "@/app/ui/style";

export function EmailLinkForm() {
  // The code sits after the "#", which only the browser can see.
  const [, formAction, pending] = useActionState(() => signInFromEmail(window.location.hash), undefined);

  return (
    <form action={formAction}>
      <button
        type="submit"
        disabled={pending}
        className={`${primary} w-full`}
      >
        {pending ? "Opening…" : "Open the case"}
      </button>
    </form>
  );
}
