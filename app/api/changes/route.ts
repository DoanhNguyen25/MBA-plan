import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TEAM = new Set(['Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương']);
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function getAdminClient() {
  if (!supabaseUrl || !serviceKey) return null;
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function GET(request: Request) {
  const supabase = getAdminClient();
  if (!supabase) return NextResponse.json({ changes: [], configured: false }, { status: 200 });

  const since = new URL(request.url).searchParams.get('since');
  let query = supabase
    .from('field_edits')
    .select('field_id,value,font_size,updated_by,updated_by_user_id,revision,updated_at')
    .order('updated_at', { ascending: true })
    .limit(1000);
  if (since && !Number.isNaN(Date.parse(since))) query = query.gt('updated_at', since);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Could not load shared edits' }, { status: 500 });
  return NextResponse.json({ changes: data ?? [], configured: true });
}

export async function POST(request: Request) {
  const supabase = getAdminClient();
  if (!supabase) return NextResponse.json({ error: 'Database is not configured' }, { status: 503 });

  let body: { fieldId?: unknown; value?: unknown; fontSize?: unknown; editor?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { fieldId, value, fontSize, editor } = body;
  if (typeof fieldId !== 'string' || !fieldId.trim() || fieldId.length > 200) {
    return NextResponse.json({ error: 'fieldId is required' }, { status: 400 });
  }
  if (typeof value !== 'string' || value.length > 20000) {
    return NextResponse.json({ error: 'value must be text up to 20,000 characters' }, { status: 400 });
  }
  const parsedFontSize = typeof fontSize === 'number' ? fontSize : Number(fontSize);
  if (!Number.isFinite(parsedFontSize) || parsedFontSize < 6 || parsedFontSize > 25) {
    return NextResponse.json({ error: 'fontSize must be between 6 and 25' }, { status: 400 });
  }
  if (typeof editor !== 'string' || !TEAM.has(editor)) {
    return NextResponse.json({ error: 'Choose one of the six team accounts' }, { status: 400 });
  }

  const { data, error } = await supabase.rpc('save_field_edit', {
    p_field_id: fieldId,
    p_value: value,
    p_font_size: parsedFontSize,
    p_editor_name: editor,
  });
  if (error) return NextResponse.json({ error: 'Could not save shared edit' }, { status: 500 });
  return NextResponse.json({ change: Array.isArray(data) ? data[0] : data });
}
