import { PrismaClient } from '@prisma/client';
import { SettingRequest, SettingResponse, SettingResponseSchema } from '@/types/setting';
import DBClient from '@/lib/db';

export class SettingService {
  private prismaClient: PrismaClient = DBClient.getInstance();

  async findByWorkspaceId(workspaceId: string): Promise<SettingResponse | null> {
    const setting = await this.prismaClient.setting.findFirst({
      where: { workspaceId },
    });

    if (!setting) {
      return null;
    }

    return SettingResponseSchema.parse(setting);
  }

  // The caller passes who is saving and for which workspace as the platform reported them for the
  // session, never as the browser sent them.
  async save(
    requestData: SettingRequest,
    { internalUserId, workspaceId }: { internalUserId: string; workspaceId: string },
  ): Promise<void> {
    const settingByWorkspace = await this.prismaClient.setting.findFirst({
      where: {
        workspaceId,
      },
    });

    if (!settingByWorkspace) {
      await this.prismaClient.setting.create({
        data: {
          type: requestData.type,
          timezone: requestData.timezone,
          // @ts-ignore
          workingHours: requestData.workingHours,
          message: requestData.message,
          createdById: internalUserId,
          senderId: requestData.senderId,
          workspaceId,
        },
      });

      return;
    }

    await this.prismaClient.setting.update({
      where: {
        id: settingByWorkspace.id,
      },
      data: {
        type: requestData.type,
        timezone: requestData.timezone,
        // @ts-ignore
        workingHours: requestData.workingHours,
        message: requestData.message,
        senderId: requestData.senderId,
        workspaceId,
      },
    });
  }
}
