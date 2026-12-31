import { Suspense } from "react";
import { safeNextPath } from "@/lib/auth/login";
import { LoginForm } from "@/app/login/login-form";
import { Welcome } from "@/app/login/welcome";

export const metadata = { title: "Sign in - Mihak" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <Welcome text="Staff sign-in. Accounts are created by the shop.">
      {/* Reading the URL happens per request, so it sits behind Suspense. */}
      <Suspense fallback={<LoginForm next="/" />}>
        <FormWithNext searchParams={searchParams} />
      </Suspense>
    </Welcome>
  );
}

async function FormWithNext({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const { next } = await searchParams;
  return <LoginForm next={safeNextPath(next)} />;
}
