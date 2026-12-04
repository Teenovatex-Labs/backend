import type { Response } from 'express';
import { getPartnerMetrics } from '../lib/partnerMetrics.js';
import type { AuthRequest } from '../middleware/auth.js';
import { partnerImpactResponseSchema } from '../schemas/partner.js';
import { prisma } from '../db.js';

const showcaseSelect = {
  slug: true,
  name: true,
  short_description: true,
  category: true,
  cover_url: true,
  tags: true,
  demo_url: true,
  github_url: true,
  tx_post_url: true,
  user: { select: { username: true, settings: { select: { public_profile: true } } } },
} as const;

type ShowcaseProject = {
  slug: string;
  name: string;
  short_description: string;
  category: string;
  cover_url: string | null;
  tags: string[];
  demo_url: string | null;
  github_url: string | null;
  tx_post_url: string | null;
  user: { username: string; settings: { public_profile: boolean } | null };
};

const toShowcaseProject = (project: ShowcaseProject) => ({
  slug: project.slug,
  name: project.name,
  short_description: project.short_description,
  category: project.category,
  cover_url: project.cover_url,
  tags: project.tags,
  demo_url: project.demo_url,
  github_url: project.github_url,
  tx_post_url: project.tx_post_url,
  display_name: project.user.settings?.public_profile === true ? project.user.username : 'a TeenovateX builder',
});

export const getPartnerImpact = async (req: AuthRequest, res: Response): Promise<void> => {
  const impact = partnerImpactResponseSchema.parse(await getPartnerMetrics());
  res.json(impact);
};

export const getPartnerShowcase = async (_req: AuthRequest, res: Response): Promise<void> => {
  const projects = await prisma.project.findMany({
    where: { showcase_opt_in: true, hidden: false, user: { is: { role: 'member', membership_status: 'active' } } },
    orderBy: { showcase_opted_in_at: 'desc' },
    select: showcaseSelect,
  });
  res.json({ projects: projects.map(toShowcaseProject) });
};

export const getPartnerShowcaseProject = async (req: AuthRequest, res: Response): Promise<void> => {
  const { slug } = req.params;
  if (typeof slug !== 'string') {
    res.status(400).json({ error: 'Invalid project slug', code: 'VALIDATION_ERROR' });
    return;
  }
  const project = await prisma.project.findFirst({
    where: { slug, showcase_opt_in: true, hidden: false, user: { is: { role: 'member', membership_status: 'active' } } },
    select: showcaseSelect,
  });
  if (!project) {
    res.status(404).json({ error: 'Showcase project not found', code: 'NOT_FOUND' });
    return;
  }
  res.json({ project: toShowcaseProject(project) });
};
