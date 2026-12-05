import { NextResponse } from "next/server";
import { fetchQuery } from "convex/nextjs";
import {
  convexAuthNextjsMiddleware,
  createRouteMatcher,
  nextjsMiddlewareRedirect,
} from "@convex-dev/auth/nextjs/server";
import { api } from "@/convex/_generated/api";

/**
 * Server components cannot read their own pathname, so we stamp it on a request
 * header here. The dashboard layout reads it back to run the per-page access
 * guard — see src/app/dashboard/layout.tsx.
 */
export const PATHNAME_HEADER = "x-hq-pathname";

// /api/leads is the public intake for website + social lead forms, so it must
// stay reachable without a session — everything else stays behind auth.
const isPublicRoute = createRouteMatcher([
  "/login",
  "/join",
  "/api/auth(.*)",
  "/api/join(.*)",
  "/api/leads",
]);

async function activeMember(getToken: () => Promise<string | undefined>) {
  try {
    const token = await getToken();
    if (!token) return null;
    return await fetchQuery(api.team.getCurrentUser, {}, { token });
  } catch (error) {
    console.error(
      "Auth check failed",
      error instanceof Error ? error.message : "error",
    );
    return null;
  }
}

export default convexAuthNextjsMiddleware(async (request, { convexAuth }) => {
  const pathname = request.nextUrl.pathname;

  if (isPublicRoute(request)) {
    // A deactivated member's JWT can still verify. Only send them into HQ
    // when getCurrentUser still returns a team member.
    if (pathname === "/login" && (await convexAuth.isAuthenticated())) {
      const user = await activeMember(() => convexAuth.getToken());
      if (user) return nextjsMiddlewareRedirect(request, "/dashboard");
    }
    return;
  }

  if (!(await convexAuth.isAuthenticated())) {
    return nextjsMiddlewareRedirect(request, "/login");
  }

  const user = await activeMember(() => convexAuth.getToken());
  if (!user) return nextjsMiddlewareRedirect(request, "/login");

  const headers = new Headers(request.headers);
  headers.set(PATHNAME_HEADER, pathname);
  return NextResponse.next({ request: { headers } });
});

export const config = {
  matcher: ["/((?!.*\\..*|_next).*)", "/", "/(api|trpc)(.*)"],
};
