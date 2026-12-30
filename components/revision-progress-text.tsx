import { WORK_STATUS } from "@/lib/utils/constants"
import { revisionProgress } from "@/lib/utils/revision-progress"

/**
 * A revision keeps the status „Atribuită” until its report, however many sheets the technicians have sent:
 * the list says beside it how far the work is.
 */
export function RevisionProgressText({ work }: { work: any }) {
  const progress = [WORK_STATUS.COMPLETED, WORK_STATUS.ARCHIVED].includes(work?.statusLucrare) ? null : revisionProgress(work)
  if (!progress) return null
  return (
    <span className="whitespace-nowrap text-xs font-medium text-emerald-700">
      {progress.done} / {progress.total} revizuite
    </span>
  )
}
