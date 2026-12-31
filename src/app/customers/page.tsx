// Compliance officer: find a customer, then open their full history.
import { CustomerSearch } from "@/app/customers/customer-search";
import { Page } from "@/app/ui/page-frame";
import { requireStaff } from "@/lib/auth/staff";
import { findCustomers } from "@/lib/customers/customers";

export const metadata = { title: "Customers - Mihak" };

export default function CustomersPage() {
  return (
    <Page title="Customers">
      <Customers />
    </Page>
  );
}

async function Customers() {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can see customers.</p>;
  }
  return <CustomerSearch newest={await findCustomers(staff.shopId, "")} />;
}
