import { $Enums } from '@prisma/client';

import { HOUR, SettingsData } from '@/constants';
import { SettingResponse } from '@/types/setting';
import AutoResponder from '@/app/components/AutoResponder';
import { saveSettings } from '@/app/actions';
import { SettingService } from '@/app/api/settings/services/setting.service';
import { CopilotAPI } from '@/utils/copilotApiUtils';
import { InternalUser } from '@/types/common';
import { sessionRecoveryFor, startPageSession } from '@/session/page-session';
import { SessionBridge } from '@/session/SessionBridge';
import { SessionStarting } from '@/session/SessionStarting';
import InvalidToken from './components/InvalidToken';

type SearchParams = { [key: string]: string | string[] | undefined };

const settingsService = new SettingService();

const populateSettingsFormData = (settings: SettingResponse, currentUserId?: string): SettingsData => {
  return {
    autoRespond: settings?.type || $Enums.SettingType.DISABLED,
    response: settings?.message || null,
    timezone: settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    selectedDays: (settings?.workingHours || [])?.map((workingHour) => ({
      day: workingHour.weekday,
      startHour: workingHour.startTime as HOUR,
      endHour: workingHour.endTime as HOUR,
    })),
    // If no senderId in settings (like in new workspace), default to current user
    senderId: settings?.senderId || currentUserId || '',
  };
};

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const pageSession = await startPageSession(searchParams);
  if (!pageSession) {
    return <SessionStarting {...await sessionRecoveryFor(searchParams)} />;
  }
  const { session, identity } = pageSession;
  // The settings decide what every client in the workspace is told, so a client's session is refused.
  if (!identity.internalUserId) {
    return <InvalidToken />;
  }

  const copilotAPI = CopilotAPI.forBearer(session.bearer);
  const [workspace, internalUsers, setting] = await Promise.all([
    copilotAPI.getWorkspace(),
    copilotAPI.getInternalUsers(),
    settingsService.findByWorkspaceId(identity.workspaceId),
  ]);
  const internalUsersWithClientAccessLimitedFalse = {
    data: (internalUsers.data ?? []).filter((user: InternalUser) => user.isClientAccessLimited !== true),
  };

  return (
    <main className="h-full">
      <SessionBridge session={session} portalUrl={workspace.portalUrl} />
      <AutoResponder
        onSave={saveSettings}
        activeSettings={{
          ...populateSettingsFormData(setting as SettingResponse, identity.internalUserId),
        }}
        internalUsers={internalUsersWithClientAccessLimitedFalse}
        workspace={workspace}
      />
    </main>
  );
}
