import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Member = { userId: string; name: string; tab?: string; fieldId?: string; changedAt: number };
const shared = globalThis as typeof globalThis & { changePlanPresence?: Map<string, Member> };
const members = shared.changePlanPresence ??= new Map<string, Member>();
const names = new Set(['Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương']);

// Local development only. Vercel instances do not share process memory.
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== 'development' || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return NextResponse.json({ error: 'Local presence unavailable' }, { status: 404 });
  }
  let body: { userId?: unknown; name?: unknown; tab?: unknown; fieldId?: unknown; action?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }); }
  if (typeof body.userId !== 'string' || body.userId.length > 100 || !body.userId || typeof body.name !== 'string' || !names.has(body.name) || !['heartbeat', 'leave'].includes(String(body.action))) {
    return NextResponse.json({ error: 'Invalid presence' }, { status: 400 });
  }
  const now = Date.now();
  for (const [id, member] of members) if (now - member.changedAt > 15000) members.delete(id);
  if (body.action === 'leave') members.delete(body.userId);
  else members.set(body.userId, { userId: body.userId, name: body.name, tab: typeof body.tab === 'string' ? body.tab.slice(0, 30) : undefined, fieldId: typeof body.fieldId === 'string' ? body.fieldId.slice(0, 200) : undefined, changedAt: now });
  return NextResponse.json({ members: [...members.values()] }, { headers: { 'Cache-Control': 'no-store' } });
}
