import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>찾는 과목이 없습니다</h1>
      <p className="lead">학정번호를 다시 확인해 주세요.</p>
      <Link href="/">과목 목록으로</Link>
    </>
  );
}
