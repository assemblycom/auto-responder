import { assemblyApi } from '@assembly-js/node-sdk';

import { Message, SendMessageErrorResponse, SendMessageRequest } from '@/types/message';
import appConfig from '@/config/app';
type SDK = Awaited<ReturnType<typeof assemblyApi>>;
import {
  ClientResponse,
  ClientResponseSchema,
  CompanyResponse,
  CompanyResponseSchema,
  InternalUsersResponseSchema,
  WorkspaceResponse,
  WorkspaceResponseSchema,
} from '@/types/common';

export class CopilotAPI {
  private constructor(private readonly sdk: Promise<SDK>) {}

  // For a person using the app: the platform is called as them, with the bearer their session token
  // was exchanged for and no app key.
  static forBearer(bearer: string): CopilotAPI {
    return new CopilotAPI(Promise.resolve(assemblyApi({ bearer })));
  }

  // For a webhook delivery: there is no browser to hold a bearer, so the platform's own token is
  // used with the app key.
  static forWebhookToken(token: string): CopilotAPI {
    return new CopilotAPI(Promise.resolve(assemblyApi({ apiKey: appConfig.copilotApiKey, token })));
  }

  async getWorkspace(): Promise<WorkspaceResponse> {
    return WorkspaceResponseSchema.parse(await (await this.sdk).retrieveWorkspace());
  }

  async getClient(id: string): Promise<ClientResponse> {
    return ClientResponseSchema.parse(await (await this.sdk).retrieveClient({ id }));
  }

  async getInternalUsers() {
    return InternalUsersResponseSchema.parse(await (await this.sdk).listInternalUsers({}));
  }

  async getCompany(id: string): Promise<CompanyResponse> {
    return CompanyResponseSchema.parse(await (await this.sdk).retrieveCompany({ id }));
  }

  async sendMessage(payload: SendMessageRequest): Promise<Partial<Message> | SendMessageErrorResponse> {
    return (await this.sdk).sendMessage({ requestBody: payload });
  }
}
