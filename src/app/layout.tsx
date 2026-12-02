import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { pickSource } from "@/lib/data";
import "./globals.css";

export const metadata: Metadata = {
  title: "스응산 마일리지 도우미",
  description: "연세대학교 스포츠응용산업학과 전공 과목 마일리지 기록과 추이",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const sample = (await pickSource()) === "sample-csv";
  return (
    <html lang="ko">
      <body>
        <header className="site-header">
          <div className="wrap">
            <Link href="/" className="brand">스응산 마일리지 도우미</Link>
            <nav className="nav">
              <Link href="/">과목</Link>
              <Link href="/plan">이수계획</Link>
              <Link href="/about">데이터 안내</Link>
            </nav>
          </div>
        </header>
        {sample && (
          <div className="banner" role="note">
            <div className="wrap">
              지금 보이는 숫자는 화면 확인용 예시 데이터입니다. 실제 수강편람 기록이 아니므로 수강신청 판단에 쓰지 마세요.
            </div>
          </div>
        )}
        <main className="wrap">{children}</main>
        <footer className="site-footer">
          <div className="wrap">학생 개인정보(학번·이름)는 수집하거나 보여 주지 않습니다. 학교 공식 서비스가 아닙니다.</div>
        </footer>
      </body>
    </html>
  );
}
