import { z } from 'zod';
import { ROLES } from './match';

const yuanSchema = z.number().int().min(0);
const defaultAmounts = {
  lightYuan: 2,
  heavyYuan: 5,
  atonementYuan: 5,
  consolationPerPlayerYuan: 1,
};

export const NightAmountsSchema = z.object({
  lightYuan: yuanSchema.default(defaultAmounts.lightYuan),
  heavyYuan: yuanSchema.default(defaultAmounts.heavyYuan),
  atonementYuan: yuanSchema.default(defaultAmounts.atonementYuan),
  consolationPerPlayerYuan: yuanSchema.default(defaultAmounts.consolationPerPlayerYuan),
}).strict().refine(
  ({ lightYuan, heavyYuan }) => heavyYuan >= lightYuan,
  { path: ['heavyYuan'], message: '重度金额不能低于微躺金额' },
);

const KookConfigSchema = z.object({
  botToken: z.string().trim().min(1),
  channelId: z.string().regex(/^\d+$/),
  userIdsByPlayerId: z.record(z.string().min(1), z.string().regex(/^\d+$/)).prefault({}),
}).strict();

const RoleWeightsSchema = z.record(
  z.enum(ROLES),
  z.record(z.string().min(1), z.number().nonnegative()),
);

export const AppConfigSchema = z.object({
  amounts: NightAmountsSchema.prefault({}),
  features: z.object({
    mvpExemption: z.boolean().default(true),
    highlightImmunity: z.boolean().default(true),
    losingStreakFuse: z.boolean().default(true),
  }).strict().prefault({}),
  copyToClipboard: z.boolean().default(true),
  kook: KookConfigSchema.optional(),
  roleWeights: RoleWeightsSchema.optional(),
}).strict();

export type NightAmounts = z.infer<typeof NightAmountsSchema>;
export type AppConfig = z.infer<typeof AppConfigSchema>;
