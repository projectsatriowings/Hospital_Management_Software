import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Support short hospital portal URLs: /hospital=KKHOSPITAL-01 -> /portal?hospital=KKHOSPITAL-01
  if (pathname.startsWith('/hospital=')) {
    const code = decodeURIComponent(pathname.slice('/hospital='.length)).trim();
    if (code) {
      const url = request.nextUrl.clone();
      url.pathname = '/portal';
      url.searchParams.set('hospital', code);
      return NextResponse.rewrite(url);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
