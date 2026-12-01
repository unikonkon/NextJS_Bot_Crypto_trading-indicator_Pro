import type { Metadata } from "next";

export const metadata: Metadata = { title: "ห้องทดสอบ" };

export default function LabLayout({ children }: { children: React.ReactNode }) {
  return children;
}
