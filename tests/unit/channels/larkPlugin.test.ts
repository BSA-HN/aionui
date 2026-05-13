/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChannelPluginConfig } from '@process/channels/types';

const mockMessageCreate = vi.fn();
const mockMessageReply = vi.fn();

vi.mock('@larksuiteoapi/node-sdk', () => ({
  AppType: { SelfBuild: 'SelfBuild' },
  Domain: { Feishu: 'Feishu' },
  LoggerLevel: { info: 'info' },
  Client: vi.fn(function MockClient() {
    return {
      im: {
        message: {
          create: mockMessageCreate,
          reply: mockMessageReply,
          patch: vi.fn(),
        },
      },
      auth: {
        tenantAccessToken: {
          internal: vi.fn(),
        },
      },
    };
  }),
  WSClient: vi.fn(function MockWSClient() {
    return { start: vi.fn() };
  }),
  EventDispatcher: vi.fn(function MockEventDispatcher() {
    return { register: vi.fn() };
  }),
}));

function createConfig(): IChannelPluginConfig {
  const now = Date.now();
  return {
    id: 'lark-test',
    type: 'lark' as const,
    name: 'Lark',
    enabled: true,
    credentials: {
      appId: 'cli_test',
      appSecret: 'secret',
    },
    status: 'created' as const,
    createdAt: now,
    updatedAt: now,
  };
}

async function createInitializedPlugin() {
  const { LarkPlugin } = await import('@process/channels/plugins/lark/LarkPlugin');
  const plugin = new LarkPlugin();
  await plugin.initialize(createConfig());
  return plugin;
}

describe('LarkPlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockResolvedValue({ data: { message_id: 'om_created' } });
    mockMessageReply.mockResolvedValue({ data: { message_id: 'om_reply' } });
  });

  it('replies to the source Lark message when replyToMessageId is set', async () => {
    const plugin = await createInitializedPlugin();

    const messageId = await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: 'answer',
      replyToMessageId: 'om_source',
    });

    expect(messageId).toBe('om_reply');
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockMessageReply).toHaveBeenCalledWith({
      path: { message_id: 'om_source' },
      data: {
        msg_type: 'interactive',
        content: expect.stringContaining('answer'),
      },
    });
  });

  it('creates a normal chat message when replyToMessageId is not set', async () => {
    const plugin = await createInitializedPlugin();

    const messageId = await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: 'answer',
    });

    expect(messageId).toBe('om_created');
    expect(mockMessageReply).not.toHaveBeenCalled();
    expect(mockMessageCreate).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: 'oc_chat_1',
        msg_type: 'interactive',
        content: expect.stringContaining('answer'),
      },
    });
  });

  it('sets card summary from reply content instead of a static preview', async () => {
    const plugin = await createInitializedPlugin();

    await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: '这是实际回复内容',
      replyToMessageId: 'om_source',
    });

    const payload = mockMessageReply.mock.calls[0][0] as { data: { content: string } };
    const card = JSON.parse(payload.data.content) as { config?: { summary?: string } };

    expect(card.config?.summary).toBe('这是实际回复内容');
  });

  it('sends interactive card replies through Lark reply API', async () => {
    const plugin = await createInitializedPlugin();
    const replyMarkup = {
      config: { wide_screen_mode: true },
      elements: [{ tag: 'markdown', content: 'card body' }],
    };

    await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: '',
      replyMarkup,
      replyToMessageId: 'om_source',
    });

    expect(mockMessageReply).toHaveBeenCalledWith({
      path: { message_id: 'om_source' },
      data: {
        msg_type: 'interactive',
        content: JSON.stringify(replyMarkup),
      },
    });
  });

  it('uses a default card summary for blank text', async () => {
    const plugin = await createInitializedPlugin();

    await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: '   ',
    });

    const payload = mockMessageCreate.mock.calls[0][0] as { data: { content: string } };
    const card = JSON.parse(payload.data.content) as { config?: { summary?: string } };

    expect(card.config?.summary).toBe('AionUi reply');
  });

  it('truncates long card summaries', async () => {
    const plugin = await createInitializedPlugin();
    const longText = 'a'.repeat(130);

    await plugin.sendMessage('oc_chat_1', {
      type: 'text',
      text: longText,
    });

    const payload = mockMessageCreate.mock.calls[0][0] as { data: { content: string } };
    const card = JSON.parse(payload.data.content) as { config?: { summary?: string } };

    expect(card.config?.summary).toHaveLength(120);
    expect(card.config?.summary?.endsWith('...')).toBe(true);
  });
});
