/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import type { IUnifiedIncomingMessage, IUnifiedOutgoingMessage } from '@process/channels/types';

const mockIsUserAuthorized = vi.fn();
const mockGeneratePairingCode = vi.fn();

vi.mock('@process/channels/pairing/PairingService', () => ({
  getPairingService: vi.fn(() => ({
    isUserAuthorized: mockIsUserAuthorized,
    generatePairingCode: mockGeneratePairingCode,
  })),
}));

vi.mock('@process/channels/actions/SystemActions', () => ({
  getChannelDefaultModel: vi.fn(),
  systemActions: [],
}));

vi.mock('@process/channels/actions/ChatActions', () => ({
  buildChatErrorResponse: vi.fn(),
  chatActions: [],
}));

vi.mock('@process/services/database', () => ({
  getDatabase: vi.fn(async () => ({
    getChannelSessions: vi.fn(() => ({ success: true, data: [] })),
  })),
}));

vi.mock('@/process/services/conversationServiceSingleton', () => ({
  conversationServiceSingleton: {
    createConversation: vi.fn(),
  },
}));

vi.mock('@process/task/workerTaskManagerSingleton', () => ({
  workerTaskManager: {
    kill: vi.fn(),
  },
}));

vi.mock('@process/utils/initStorage', () => ({
  ProcessConfig: {
    get: vi.fn(),
  },
}));

vi.mock('@process/services/i18n', () => ({
  default: {
    t: vi.fn((key: string) => key),
  },
}));

vi.mock('@process/agent/AgentRegistry', () => ({
  agentRegistry: {
    getAllAgents: vi.fn(() => []),
  },
}));

function createLarkMessage(id: string): IUnifiedIncomingMessage {
  return {
    id,
    platform: 'lark',
    chatId: 'oc_chat_1',
    user: {
      id: 'ou_user_1',
      displayName: 'User 1',
    },
    content: {
      type: 'text',
      text: 'hello',
    },
    timestamp: Date.now(),
  };
}

describe('ActionExecutor Lark replies', () => {
  it('adds the incoming Lark message id to immediate platform replies', async () => {
    mockIsUserAuthorized.mockResolvedValue(false);
    mockGeneratePairingCode.mockResolvedValue({ code: 'ABCD12', expiresAt: Date.now() + 10 * 60 * 1000 });

    const sendMessage = vi.fn(async (_chatId: string, _message: IUnifiedOutgoingMessage) => 'om_sent');
    const plugin = {
      type: 'lark',
      sendMessage,
      editMessage: vi.fn(),
    };
    const pluginManager = {
      getAllPlugins: vi.fn(() => [plugin]),
    };
    const sessionManager = {
      getSession: vi.fn(),
    };
    const pairingService = {
      isUserAuthorized: mockIsUserAuthorized,
    };

    const { ActionExecutor } = await import('@process/channels/gateway/ActionExecutor');
    const executor = new ActionExecutor(pluginManager as never, sessionManager as never, pairingService as never);
    await executor.getMessageHandler()(createLarkMessage('om_incoming'));

    expect(sendMessage).toHaveBeenCalledWith(
      'oc_chat_1',
      expect.objectContaining({
        replyToMessageId: 'om_incoming',
      })
    );
  });
});
