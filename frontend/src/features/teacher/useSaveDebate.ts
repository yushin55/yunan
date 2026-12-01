import { useEffect } from "react";
import type { RoomState } from "../room/useRoom";
import { gameKey, loadDebate, saveDebate, type PhaseNotes } from "./teacherStorage";

/**
 * Keeps a finished game (and later edits or notes) in the teacher's debate history. The group's own
 * screen and the class screen both run it, so a group is kept whether or not the teacher opened it.
 */
export function useSaveDebate(state: RoomState | null, notes: PhaseNotes, practice = false) {
  const { room, participants, rounds, host } = state ?? {};
  useEffect(() => {
    if (!room || !participants || !rounds || !host) return;
    // A game ended before anyone spoke leaves nothing to keep.
    if ((room.phase !== "reveal" && room.phase !== "ended") || (!rounds.reveal && !rounds.transcript.length)) return;
    const key = gameKey(room.roomId, room.createdAt);
    saveDebate({
      key,
      roomId: room.roomId,
      roomCode: room.code,
      ...(room.group ? { group: room.group } : {}),
      topic: room.topic,
      createdAt: room.createdAt,
      // Until the teacher ends the game, keep the time the result was first shown.
      endedAt: room.endedAt ?? loadDebate(key)?.endedAt ?? Date.now(),
      practice,
      participants,
      transcript: rounds.transcript,
      moderation: host.moderation,
      reveal: rounds.reveal,
      summary: rounds.summary,
      settings: room.settings,
      notes,
    });
  }, [room, participants, rounds, host, notes, practice]);
}
