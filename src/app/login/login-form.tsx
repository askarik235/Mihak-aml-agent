"use client";

import { useActionState } from "react";
import { signIn, type LoginState } from "@/app/login/actions";
import { input, primary, problem } from "@/app/ui/style";

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState<LoginState, FormData>(signIn, {});

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <input type="hidden" name="next" value={next} />
      <label className="flex flex-col gap-2 text-sm text-soft">
        Email
        <input
          name="email"
          type="email"
          autoComplete="username"
          required
          className={input}
        />
      </label>
      <label className="flex flex-col gap-2 text-sm text-soft">
        Password
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className={input}
        />
      </label>
      {state.error && (
        <p role="alert" className={problem}>
          {state.error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className={primary}
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
