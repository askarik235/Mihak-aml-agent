import { EmailLinkForm } from "@/app/login/email/email-link-form";
import { Welcome } from "@/app/login/welcome";

export const metadata = { title: "Open the case - Mihak" };

// Opened from the alert email. Opening it does nothing yet: mail scanners open
// links too, and would use up the one-time code. Pressing the button signs in.
export default function EmailLinkPage() {
  return (
    <Welcome text="A sale is waiting for your review. This signs you in as the compliance officer.">
      <EmailLinkForm />
    </Welcome>
  );
}
