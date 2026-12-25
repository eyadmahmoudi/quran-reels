import { NextRequest, NextResponse } from 'next/server'
import { searchQuran } from '@/lib/arabic-search'

const MAX_RESULTS = 40
const MAX_QUERY_LENGTH = 300

export function GET(req: NextRequest) {
  const query = req.nextUrl.searchParams.get('q')?.trim().slice(0, MAX_QUERY_LENGTH) ?? ''
  const { total, hits } = searchQuran(query, MAX_RESULTS)
  return NextResponse.json({ results: hits, total })
}
