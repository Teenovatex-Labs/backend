import type { Request, Response } from 'express';
import type { PartnerInquiryKind } from '@prisma/client';
import { prisma } from '../db.js';
import { sendContactMessage } from '../lib/resend.js';

const inquiryKindForTopic = (topic: string): PartnerInquiryKind | null => {
  if (topic === 'sponsor') return 'sponsorship';
  if (topic === 'partner' || topic === 'donate') return 'other';
  return null;
};

export const submitContact = async (req: Request, res: Response): Promise<void> => {
  const { name, email, topic, message, website } = req.body as {
    name: string;
    email: string;
    topic: string;
    message: string;
    website?: string;
  };

  // Honeypot tripped: pretend it worked so the bot learns nothing.
  if (website) {
    res.json({ message: 'Message sent' });
    return;
  }

  const kind = inquiryKindForTopic(topic);
  if (kind) {
    try {
      await prisma.partnerInquiry.create({
        data: { email, name, source_topic: topic, kind, message },
      });
    } catch {
      console.error('Partner inquiry save failed');
    }
  }

  try {
    await sendContactMessage({ name, email, topic, message });
    res.json({ message: 'Message sent' });
  } catch {
    res.status(502).json({ error: "We couldn't send that just now. Please try again.", code: 'CONTACT_SEND_FAILED' });
  }
};
