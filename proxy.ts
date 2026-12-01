import { clerkMiddleware } from '@clerk/nextjs/server';

// Clerk odczytuje sesję z ciasteczek, żeby trasy API wiedziały, czyja jest biblioteka. Same strony są publiczne —
// bez logowania czytnik działa lokalnie, a chmura i AI wymagają konta.
export default clerkMiddleware();

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
};
