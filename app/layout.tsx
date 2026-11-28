import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Change Plan · Nhóm 3',
  description: 'Không gian cộng tác chỉnh sửa Change Plan B2—B6 và Canvas A3.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="vi"><body>{children}</body></html>;
}
