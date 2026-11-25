import type { Metadata } from "next";

import { ReportBox } from "@/components/site/ReportBox";
import { reportFrom } from "@/components/site/report";

/** Personal: one person's report. Never in a search engine. */
export const metadata: Metadata = {
  title: "report a bug or idea",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * `/report`. `from` is the page the link was on, read back only as a site
 * path; anything else is no page. The box itself runs in the browser with the session cookie.
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const { from } = await searchParams;
  return <ReportBox from={reportFrom(from)} />;
}
