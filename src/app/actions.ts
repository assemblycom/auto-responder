'use server';

import { SettingService } from '@/app/api/settings/services/setting.service';
import { SettingsData } from '@/constants';
import { SESSION_ENDED, SessionEnded } from '@/session/constants';
import { SessionUnavailableError, verifySessionBearer } from '@/session/platform-session';
import { SettingRequestSchema } from '@/types/setting';

/**
 * Saves the workspace's auto-response settings. A server action can be called by anyone who can
 * reach this app, so the bearer is checked with the platform on every call, and the workspace and
 * user come from that answer.
 */
export async function saveSettings(bearer: string | null, data: SettingsData): Promise<void | SessionEnded> {
  let identity;
  try {
    identity = await verifySessionBearer(bearer);
  } catch (error: unknown) {
    if (error instanceof SessionUnavailableError) throw new Error('Settings could not be saved. Please try again.');
    throw error;
  }
  if (!identity) return SESSION_ENDED;
  if (!identity.internalUserId) throw new Error('Only internal users can change these settings.');

  const setting = SettingRequestSchema.parse({
    type: data.autoRespond,
    message: data.response,
    timezone: data.timezone,
    workingHours: Array.isArray(data.selectedDays)
      ? data.selectedDays.map((selectedDay) => ({
          weekday: selectedDay.day,
          startTime: selectedDay.startHour,
          endTime: selectedDay.endHour,
        }))
      : data.selectedDays,
    senderId: data.senderId,
  });
  await new SettingService().save(setting, {
    internalUserId: identity.internalUserId,
    workspaceId: identity.workspaceId,
  });
}
