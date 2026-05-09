/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { toUnifiedIncomingMessage } from '@process/channels/plugins/lark/LarkAdapter';

describe('toUnifiedIncomingMessage', () => {
  it('extracts text from Lark rich text post messages', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_msg_1',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: JSON.stringify({
            title: '活跃状态',
            content: [[{ tag: 'text', text: '真正的问题内容' }]],
          }),
          create_time: '1700000000000',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.content).toEqual({ type: 'text', text: '真正的问题内容' });
  });

  it('uses localized post body before title fallback', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_msg_2',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: JSON.stringify({
            post: {
              zh_cn: {
                title: '活跃状态',
                content: [
                  [
                    { tag: 'at', user_name: 'Alice' },
                    { tag: 'text', text: ' 请看这个问题' },
                  ],
                ],
              },
            },
          }),
          create_time: '1700000000000',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.content.text).toBe('Alice 请看这个问题');
  });

  it('preserves the parent message id for Lark reply messages', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_reply',
          chat_id: 'oc_chat_1',
          parent_id: 'om_parent',
          root_id: 'om_root',
          message_type: 'text',
          content: JSON.stringify({ text: '追问内容' }),
          create_time: '1700000000000',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.content.text).toBe('追问内容');
    expect(msg?.replyToMessageId).toBe('om_parent');
  });

  it('falls back to root id when parent id is missing', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_reply',
          chat_id: 'oc_chat_1',
          root_id: 'om_root',
          message_type: 'text',
          content: JSON.stringify({ text: '根消息回复' }),
          create_time: '1700000000000',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.replyToMessageId).toBe('om_root');
  });

  it('handles plain string text payloads', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_text',
          chat_id: 'oc_chat_1',
          message_type: 'text',
          content: 'plain text payload',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.content.text).toBe('plain text payload');
  });

  it('handles empty text payloads', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_empty',
          chat_id: 'oc_chat_1',
          message_type: 'text',
        },
        sender: {
          sender_id: { user_id: 'user_1' },
        },
      },
    });

    expect(msg?.content.text).toBe('');
  });

  it('extracts attachment metadata with safe fallbacks', () => {
    const imageMsg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_image',
          chat_id: 'oc_chat_1',
          message_type: 'image',
          content: JSON.stringify({ image_key: 'img_key' }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });
    const fileMsg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_file',
          chat_id: 'oc_chat_1',
          message_type: 'file',
          content: JSON.stringify({ file_key: 'file_key', file_name: 'report.pdf' }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });
    const audioMsg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_audio',
          chat_id: 'oc_chat_1',
          message_type: 'audio',
          content: JSON.stringify({ file_key: 'audio_key', duration: 42 }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(imageMsg?.content.attachments?.[0].fileId).toBe('img_key');
    expect(fileMsg?.content.attachments?.[0]).toMatchObject({ fileId: 'file_key', fileName: 'report.pdf' });
    expect(audioMsg?.content.attachments?.[0]).toMatchObject({ fileId: 'audio_key', duration: 42 });
  });

  it('uses empty attachment metadata when payload fields are invalid', () => {
    const imageMsg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_image',
          chat_id: 'oc_chat_1',
          message_type: 'image',
          content: 'not-json',
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });
    const audioMsg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_audio',
          chat_id: 'oc_chat_1',
          message_type: 'audio',
          content: JSON.stringify({ file_key: 123, duration: '42' }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(imageMsg?.content.attachments?.[0].fileId).toBe('');
    expect(audioMsg?.content.attachments?.[0]).toMatchObject({ fileId: '', duration: 0 });
  });

  it('falls back to title or serialized content for unsupported post shapes', () => {
    const titleOnly = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_title',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: JSON.stringify({ title: '标题内容' }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });
    const rawPost = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_raw',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: 'raw post text',
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(titleOnly?.content.text).toBe('标题内容');
    expect(rawPost?.content.text).toBe('raw post text');
  });

  it('extracts post rows with links, plain content, and unknown node names', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_mixed_post',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: JSON.stringify({
            content: [
              [{ tag: 'a', text: 'link text' }],
              { tag: 'text', text: 'single node row' },
              [{ tag: 'img', name: 'image name' }],
              [null],
            ],
          }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(msg?.content.text).toBe(['link text', 'single node row', 'image name'].join('\n'));
  });

  it('serializes post payloads without supported locale bodies', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_post',
          chat_id: 'oc_chat_1',
          message_type: 'post',
          content: JSON.stringify({ post: { fr_fr: { title: 'bonjour' } } }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(msg?.content.text).toBe('{"post":{"fr_fr":{"title":"bonjour"}}}');
  });

  it('stringifies unknown message content safely', () => {
    const msg = toUnifiedIncomingMessage({
      event: {
        message: {
          message_id: 'om_unknown',
          chat_id: 'oc_chat_1',
          message_type: 'unknown',
          content: JSON.stringify({ foo: 'bar' }),
        },
        sender: { sender_id: { user_id: 'user_1' } },
      },
    });

    expect(msg?.content.text).toBe('{"foo":"bar"}');
  });
});
