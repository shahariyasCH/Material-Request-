import { redirect } from "next/navigation";

// The phone's back arrow goes one level up from /issue/direct/new or /issue/direct/5: land on the direct issue list.
export default function DirectIssueIndex() {
  redirect("/issue?view=direct");
}
