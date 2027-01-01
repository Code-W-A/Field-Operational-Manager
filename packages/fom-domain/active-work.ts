/**
 * A technician starts one simple ticket at a time. The refusal names the one in progress, so that it
 * can be found in the list. Older apps recognise the beginning and keep their own sentence.
 */
export function activeWorkMessage(ticket: string): string {
  const which = ticket.trim().replace(/\.+$/, "");
  return `Ai deja o intervenție în lucru${which && `: ${which}`}. Revino la ea înainte de a începe alta.`;
}

/** The ticket named in the refusal; empty for the sentence of an older server. */
export const activeWorkOf = (message: string): string =>
  /^Ai deja o intervenție în lucru: (.+)\. Revino la ea înainte de a începe alta\.$/.exec(message)?.[1] || "";
