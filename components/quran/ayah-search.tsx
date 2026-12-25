"use client";

import { useState, useEffect, useRef } from "react";
import {
  Search,
  Loader2,
  AlertCircle,
  Sparkles,
  BookOpen,
  MessageCircle,
  ArrowRight,
} from "lucide-react";
import { useReel } from "@/lib/reel-context";
import { searchAyahs, fetchSurahs } from "@/lib/quran-api";
import {
  DOWNLOAD_MB,
  isConceptSearchReady,
  isModelOnDevice,
  loadConceptSearch,
  searchByConcept,
} from "@/lib/concept-search";
import { ASK_DISCLAIMER, askQuestion, type AskResult } from "@/lib/ask";
import { ASK_LIMITS } from "@/lib/ask-limits";
import type { Surah } from "@/lib/quran-types";
import { CommandDialog, CommandList } from "@/components/ui/command";
import { Progress } from "@/components/ui/progress";

type Mode = "exact" | "concept" | "ask";

interface ResultItem {
  verse_key: string;
  text: string;
  translation?: string;
  score?: number;
  matched?: "lexical" | "semantic";
}

/**
 * Render an answer string that contains [S:V] verse citations by
 * wrapping each citation in a small subtle pill so it visually
 * connects to the verse cards below.
 */
function renderAnswerWithCitations(answer: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re = /\[(\d{1,3})\s*[:：]\s*(\d{1,3})\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = re.exec(answer)) !== null) {
    if (match.index > last) {
      parts.push(answer.slice(last, match.index));
    }
    parts.push(
      <span
        key={`c${key++}`}
        className="inline-block rounded bg-subtle px-1 py-0.5 font-mono text-[11px] text-ink-secondary"
      >
        {match[1]}:{match[2]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < answer.length) parts.push(answer.slice(last));
  return parts;
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div
      role="alert"
      dir="rtl"
      className="mx-3 my-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-[12px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <div className="flex-1">{message}</div>
    </div>
  );
}

export function AyahSearch() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("exact");

  // Search state (exact + concept).
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ResultItem[]>([]);
  /** All the verses that match, also those the list leaves out. */
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // The model for the concept tab: big, so only loaded after a click.
  const [modelReady, setModelReady] = useState(isConceptSearchReady);
  const [modelProgress, setModelProgress] = useState<number | null>(null);
  const [modelOnDevice, setModelOnDevice] = useState(false);

  // Ask (chat) state.
  const [askInput, setAskInput] = useState("");
  const [askResult, setAskResult] = useState<AskResult | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [askLoading, setAskLoading] = useState(false);

  const [surahs, setSurahs] = useState<Surah[]>([]);
  const requestIdRef = useRef(0);
  const askReqIdRef = useRef(0);

  const { setConfig } = useReel();

  useEffect(() => {
    fetchSurahs()
      .then(setSurahs)
      .catch((e) => console.error("Failed to load surahs:", e));
  }, []);

  const loadModel = async () => {
    setError(null);
    setModelProgress(0);
    try {
      await loadConceptSearch(setModelProgress);
      setModelReady(true);
    } catch (e) {
      console.error("Failed to load the search model:", e);
      setError("تعذّر تحميل البحث بالمفهوم. تحقق من الإنترنت ثم حاول مرة أخرى.");
    } finally {
      setModelProgress(null);
    }
  };

  // Re-run search on query OR mode change with 500 ms debounce.
  // Only fires for exact + concept modes; ask mode is submit-on-enter.
  useEffect(() => {
    const myReqId = ++requestIdRef.current;
    if (mode === "ask" || (mode === "concept" && !modelReady)) return;
    setError(null);
    const longEnough = query.trim().length >= 2;
    setLoading(longEnough);
    if (!longEnough) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        if (mode === "exact") {
          const r = await searchAyahs(query);
          if (myReqId === requestIdRef.current) {
            setResults(r.results);
            setTotal(r.total);
          }
        } else {
          const r = await searchByConcept(query);
          if (myReqId === requestIdRef.current) setResults(r);
        }
      } catch (e) {
        console.error("Search error:", e);
        if (myReqId === requestIdRef.current) {
          setError("تعذّر البحث الآن. تحقق من الإنترنت ثم حاول مرة أخرى.");
          setResults([]);
        }
      } finally {
        if (myReqId === requestIdRef.current) setLoading(false);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [query, mode, modelReady]);

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setResults([]);
    setError(null);
    setLoading(false);
    setAskError(null);
    if (next === "concept") {
      setModelReady(isConceptSearchReady());
      isModelOnDevice().then(setModelOnDevice);
    }
  };

  const handleSelect = (verseKey: string) => {
    const [surahIdStr, verseIdStr] = verseKey.split(":");
    const surahId = parseInt(surahIdStr, 10);
    const verseId = parseInt(verseIdStr, 10);
    const selectedSurah = surahs.find((s) => s.id === surahId);
    if (selectedSurah) {
      setConfig({
        surah: selectedSurah,
        startVerse: verseId,
        endVerse: verseId,
      });
      setOpen(false);
      setQuery("");
      setAskInput("");
    }
  };

  const submitAsk = async () => {
    const q = askInput.trim();
    if (q.length < 2 || askLoading) return;
    const myReq = ++askReqIdRef.current;
    setAskError(null);
    setAskResult(null);
    setAskLoading(true);
    try {
      const r = await askQuestion(q);
      if (myReq === askReqIdRef.current) setAskResult(r);
    } catch (e) {
      if (myReq === askReqIdRef.current) {
        setAskError(e instanceof Error ? e.message : "تعذّرت الإجابة الآن.");
      }
    } finally {
      if (myReq === askReqIdRef.current) setAskLoading(false);
    }
  };

  const isConcept = mode === "concept";
  const isAsk = mode === "ask";
  const needsModel = isConcept && !modelReady;

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 rounded-[10px] border border-border-subtle bg-surface px-3 py-2.5 text-sm text-ink-tertiary transition-all hover:border-border-default hover:text-ink-secondary"
      >
        <Search className="h-4 w-4" />
        <span>ابحث عن آية، مفهوم، أو اسأل سؤالاً...</span>
      </button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="البحث في القرآن"
        description="ابحث عن آية بالنص أو بالمفهوم، أو اسأل سؤالاً"
      >
        {/* Mode tabs */}
        <div className="flex items-center gap-1 border-b px-2 py-1.5">
          <button
            type="button"
            onClick={() => switchMode("exact")}
            className={
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors " +
              (mode === "exact"
                ? "bg-subtle text-ink-primary"
                : "text-ink-tertiary hover:text-ink-secondary")
            }
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>نص دقيق</span>
          </button>
          <button
            type="button"
            onClick={() => switchMode("concept")}
            className={
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors " +
              (mode === "concept"
                ? "bg-subtle text-ink-primary"
                : "text-ink-tertiary hover:text-ink-secondary")
            }
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>بالمفهوم / الشعور</span>
          </button>
          <button
            type="button"
            onClick={() => switchMode("ask")}
            className={
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors " +
              (mode === "ask"
                ? "bg-subtle text-ink-primary"
                : "text-ink-tertiary hover:text-ink-secondary")
            }
          >
            <MessageCircle className="h-3.5 w-3.5" />
            <span>اسأل</span>
          </button>
        </div>

        {/* === ASK MODE — chat-style input + answer === */}
        {isAsk && (
          <>
            <div className="border-b px-3 py-2">
              <div className="flex items-end gap-2">
                <textarea
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submitAsk();
                    }
                  }}
                  placeholder="اسأل أي شيء — Ask anything..."
                  aria-label="سؤالك"
                  maxLength={ASK_LIMITS.characters}
                  dir="auto"
                  rows={2}
                  autoFocus
                  className="flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
                />
                <button
                  type="button"
                  onClick={submitAsk}
                  disabled={askInput.trim().length < 2 || askLoading}
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-ink-primary text-surface transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="إرسال السؤال"
                >
                  {askLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowRight className="h-4 w-4" />
                  )}
                </button>
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-ink-tertiary" dir="rtl">
                <span>Enter للإرسال، وShift+Enter لسطر جديد</span>
                <span className="tabular-nums" dir="ltr">
                  {askInput.trim().length} / {ASK_LIMITS.characters}
                </span>
              </div>
            </div>

            <div className="max-h-[440px] overflow-y-auto overscroll-contain touch-pan-y">
              {!askLoading && !askResult && !askError && (
                <div className="px-4 py-6 text-center text-[12px] text-ink-tertiary" dir="rtl">
                  <div className="mb-2 font-medium text-ink-secondary">
                    اسأل عن القرآن كأنك في محادثة
                  </div>
                  <div className="mx-auto max-w-md space-y-1.5 text-right">
                    <div>• <em>حكم شرب الخمر</em>: الآيات التي تذكر الحكم</div>
                    <div>• <em>أشعر بالحزن</em>: آيات للمواساة</div>
                    <div>• <em>من هو عدو موسى</em>: الجواب مع الآية</div>
                    <div>• أو اكتب جزءاً من آية لتعرف موضعها</div>
                  </div>
                </div>
              )}

              {askLoading && (
                <div className="flex flex-col items-center justify-center gap-2 py-10 text-ink-tertiary">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span className="text-[11px]" dir="rtl">نبحث في القرآن ونكتب الإجابة…</span>
                </div>
              )}

              {askError && (
                <ErrorBox message={askError} />
              )}

              {askResult && askResult.answer && (
                <div className="px-4 py-4">
                  {/* Answer */}
                  <div
                    className="whitespace-pre-wrap text-[14px] leading-relaxed text-ink-primary"
                    dir="auto"
                  >
                    {renderAnswerWithCitations(askResult.answer)}
                  </div>

                  <p className="mt-3 text-[11px] text-ink-tertiary" dir="rtl">
                    {ASK_DISCLAIMER}
                  </p>

                  {/* Cited verse cards */}
                  {askResult.cited_verses.length > 0 && (
                    <div className="mt-4 space-y-2 border-t pt-3">
                      <div className="text-[11px] font-medium text-ink-tertiary" dir="rtl">
                        الآيات المذكورة — اضغط على آية لاستخدامها في الفيديو
                      </div>
                      {askResult.cited_verses.map((v) => {
                        const [sId, vId] = v.verse_key.split(":");
                        const surahName =
                          surahs.find((s) => s.id === parseInt(sId))
                            ?.name_arabic || `سورة ${sId}`;
                        return (
                          <button
                            key={v.verse_key}
                            type="button"
                            onClick={() => handleSelect(v.verse_key)}
                            className="flex w-full cursor-pointer flex-col items-end gap-1 rounded-[6px] border border-border-subtle px-3 py-3 text-left transition-colors hover:bg-subtle active:bg-border-subtle"
                          >
                            <span
                              className="font-uthmani text-right text-[18px] leading-[2.1] text-ink-primary"
                              dir="rtl"
                            >
                              {v.text}
                            </span>
                            <span
                              className="w-full text-right text-[12px] italic leading-snug text-ink-secondary"
                              dir="ltr"
                            >
                              {v.translation}
                            </span>
                            <span className="flex w-full items-center justify-end gap-2 text-[12px] text-ink-tertiary">
                              <span>
                                {surahName} • آية {vId}
                              </span>
                              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px]">
                                {v.verse_key}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* === EXACT + CONCEPT MODES — single-line search === */}
        {!isAsk && (
          <>
            <div className="flex items-center border-b px-3 h-12">
              <input
                type="text"
                placeholder={
                  isConcept
                    ? "اكتب موضوعاً أو شعوراً — Type a concept or feeling..."
                    : "ابحث عن آية..."
                }
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                dir={isConcept ? "auto" : "rtl"}
                autoFocus
                className="flex h-10 w-full bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            <CommandList className="max-h-[440px] overflow-y-auto overscroll-contain touch-pan-y">
              {needsModel && (
                <div
                  className="flex flex-col items-center gap-3 px-4 py-6 text-center text-[12px] text-ink-tertiary"
                  dir="rtl"
                >
                  <p className="max-w-sm leading-relaxed">
                    البحث بالمفهوم يعمل داخل متصفحك.{" "}
                    {modelOnDevice
                      ? "ملفاته محفوظة على جهازك من زيارة سابقة."
                      : `يحتاج إلى تنزيل ${DOWNLOAD_MB} ميغابايت مرة واحدة. الأفضل استعمال شبكة Wi-Fi.`}
                  </p>
                  {modelProgress === null ? (
                    <button
                      type="button"
                      onClick={loadModel}
                      className="rounded-[8px] bg-accent-primary px-4 py-2 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                    >
                      {modelOnDevice
                        ? "تشغيل البحث بالمفهوم"
                        : `تنزيل البحث بالمفهوم (${DOWNLOAD_MB} ميغابايت)`}
                    </button>
                  ) : (
                    <div className="w-full max-w-xs">
                      <Progress value={modelProgress} aria-label="تقدم التنزيل" />
                      <p className="mt-2 tabular-nums">
                        {modelProgress < 99 ? `جارٍ التنزيل… ${modelProgress}%` : "جارٍ التشغيل…"}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {!needsModel &&
                !loading &&
                !error &&
                results.length === 0 &&
                query.length < 2 && (
                  <div className="py-6 px-4 text-center text-[12px] text-ink-tertiary" dir="rtl">
                    {isConcept ? (
                      <>
                        جرّب مثلاً: <em>أنا حزين</em>، <em>التوكل على الله</em>،{" "}
                        <em>patience</em>.
                      </>
                    ) : (
                      <>اكتب حرفين على الأقل من الآية.</>
                    )}
                  </div>
                )}

              {loading && (
                <div className="flex flex-col items-center justify-center gap-2 py-6 text-ink-tertiary">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              )}

              {!loading && error && (
                <ErrorBox message={error} />
              )}

              {!needsModel &&
                !loading &&
                !error &&
                query.length > 1 &&
                results.length === 0 && (
                  <div className="py-6 text-center text-[13px] text-ink-tertiary" dir="rtl">
                    لا توجد آيات لهذا البحث: «{query}»
                  </div>
                )}

              {!loading && results.length > 0 && (
                <div className="p-2">
                  <div className="px-2 py-1.5 text-xs font-medium text-ink-tertiary" dir="rtl">
                    {isConcept
                      ? `أقرب الآيات: ${results.length}`
                      : `عدد الآيات: ${total}` +
                        (total > results.length ? ` (تظهر أول ${results.length})` : "")}
                  </div>
                  <div className="mt-1 flex flex-col gap-1">
                    {results.map((result) => {
                      const [surahId, verseId] = result.verse_key.split(":");
                      const surahName =
                        surahs.find((s) => s.id === parseInt(surahId))
                          ?.name_arabic || `سورة ${surahId}`;
                      return (
                        <button
                          key={result.verse_key}
                          type="button"
                          onClick={() => handleSelect(result.verse_key)}
                          className="flex w-full cursor-pointer flex-col items-end gap-1 rounded-[6px] px-3 py-3 text-left transition-colors hover:bg-subtle active:bg-border-subtle"
                        >
                          <span
                            className="font-uthmani text-right text-[18px] leading-[2.1] text-ink-primary"
                            dir="rtl"
                            dangerouslySetInnerHTML={{ __html: result.text }}
                          />
                          {isConcept && result.translation && (
                            <span
                              className="w-full text-right text-[12px] italic leading-snug text-ink-secondary"
                              dir="ltr"
                            >
                              {result.translation}
                            </span>
                          )}
                          <span className="flex w-full items-center justify-end gap-2 text-[12px] text-ink-tertiary">
                            <span>
                              {surahName} • آية {verseId}
                            </span>
                            {isConcept && result.matched === "lexical" && (
                              <span
                                className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                                title="الآية تحتوي على كلمات البحث"
                              >
                                نص مطابق
                              </span>
                            )}
                            {isConcept &&
                              result.matched === "semantic" &&
                              typeof result.score === "number" && (
                                <span
                                  className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px]"
                                  title="درجة التشابه في المعنى"
                                >
                                  {(result.score * 100).toFixed(0)}%
                                </span>
                              )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </CommandList>
          </>
        )}
      </CommandDialog>
    </>
  );
}
