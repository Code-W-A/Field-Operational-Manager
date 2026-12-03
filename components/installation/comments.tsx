"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { commandId, installationApi, installationRequest } from "@/lib/installations/client";
import { installationCommentMaxLength, type InstallationComment, type InstallationCommentPage } from "@/types/installation";

const dateFormat = new Intl.DateTimeFormat("ro-RO", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Bucharest",
});

export function InstallationComments({ workId, canAppend, legacy }: { workId: string; canAppend: boolean; legacy?: string }) {
  const [page, setPage] = useState<InstallationCommentPage>();
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const pending = useRef<{ text: string; id: string } | null>(null);

  const load = useCallback(async (cursor?: number, isCurrent: () => boolean = () => true) => {
    setLoading(true);
    setLoadError("");
    try {
      const path = `${installationApi(workId)}?comments=1${cursor ? `&commentCursor=${cursor}` : ""}`;
      const result: InstallationCommentPage = await installationRequest(path);
      if (isCurrent()) setPage((previous) => ({
        comments: cursor ? [...(previous?.comments || []), ...result.comments] : result.comments,
        nextCursor: result.nextCursor,
      }));
    } catch (error) {
      if (isCurrent()) setLoadError(error instanceof Error ? error.message : "Istoricul nu s-a putut încărca.");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [workId]);

  useEffect(() => {
    let active = true;
    void load(undefined, () => active);
    return () => { active = false; };
  }, [load]);

  async function appendComment() {
    const value = text.trim();
    if (!value || saving || loading) return;
    if (pending.current?.text !== value) pending.current = { text: value, id: commandId() };
    setSaving(true);
    setSaveError("");
    try {
      const comment: InstallationComment = await installationRequest(installationApi(workId), {
        action: "add_comment", text: value, requestId: pending.current.id,
      });
      setPage((previous) => previous ? {
        ...previous,
        comments: [comment, ...previous.comments.filter((entry) => entry.id !== comment.id)],
      } : previous);
      setText("");
      pending.current = null;
      if (!page) await load();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Comentariul nu s-a putut salva.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">Cerințe de instalare / Comentarii</h3>
      {canAppend && (
        <div className="space-y-2">
          <Label htmlFor="next-installation-comment">Comentariu pentru următoarea fișă</Label>
          <Textarea id="next-installation-comment" value={text} onChange={(event) => setText(event.target.value)}
            maxLength={installationCommentMaxLength} disabled={saving} />
          <Button type="button" size="sm" onClick={() => void appendComment()} disabled={saving || loading || !text.trim()}>
            {saving ? "Se adaugă…" : "Adaugă comentariu"}
          </Button>
          {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
        </div>
      )}
      {!page && loading && <p role="status" className="text-sm text-muted-foreground">Se încarcă istoricul…</p>}
      {page?.comments.length ? (
        <ol className="space-y-3 border-l pl-3" aria-label="Istoric cerințe de instalare">
          {page.comments.map((comment) => (
            <li key={comment.id} className="space-y-1">
              <p className="text-xs text-muted-foreground">
                {comment.authorName} · <time dateTime={comment.createdAt}>{dateFormat.format(new Date(comment.createdAt))}</time>
              </p>
              <p className="whitespace-pre-wrap break-words text-sm">{comment.text}</p>
            </li>
          ))}
        </ol>
      ) : page && !legacy ? <p className="text-sm text-muted-foreground">Nu au fost specificate cerințe de instalare.</p> : null}
      {page?.nextCursor && (
        <Button type="button" variant="outline" size="sm" onClick={() => void load(page.nextCursor!)} disabled={loading || saving}>
          Încarcă intrările mai vechi
        </Button>
      )}
      {loadError && (
        <div role="alert" className="space-y-1">
          <p className="text-sm text-destructive">{loadError}</p>
          {!page && <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading || saving}>Reîncarcă istoricul</Button>}
        </div>
      )}
      {legacy && <p className="whitespace-pre-wrap break-words text-sm">{legacy}</p>}
    </section>
  );
}
