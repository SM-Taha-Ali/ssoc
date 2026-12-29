import mongoose from 'mongoose';

const integrationConfigSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      index: true
    },
    geminiApiKey: {
      type: String,
      default: ''
    },
    geminiModel: {
      type: String,
      default: 'gemini-helium'
    },
    geminiThinkingLevel: {
      type: String,
      enum: ['minimal', 'low', 'medium', 'high'],
      default: 'medium'
    },
    emailProvider: {
      type: String,
      enum: ['manual', 'smtp', 'resend'],
      default: 'manual'
    },
    smtp: {
      host: { type: String, default: '' },
      port: { type: Number, default: 587 },
      secure: { type: Boolean, default: false },
      user: { type: String, default: '' },
      pass: { type: String, default: '' },
      fromEmail: { type: String, default: '' },
      fromName: { type: String, default: '' }
    },
    resend: {
      apiKey: { type: String, default: '' },
      fromEmail: { type: String, default: '' }
    },
    imap: {
      host: { type: String, default: '' },
      port: { type: Number, default: 993 },
      secure: { type: Boolean, default: true },
      user: { type: String, default: '' },
      pass: { type: String, default: '' },
      enabled: { type: Boolean, default: false },
      lastCheckedAt: { type: Date }
    },
    inboundWebhookSecret: {
      type: String,
      default: ''
    },
    apolloApiKey: {
      type: String,
      default: ''
    },
    freelancer: {
      apiToken: { type: String, default: '' },
      profileUsername: { type: String, default: '' },
      enabled: { type: Boolean, default: true }
    },
    upwork: {
      profileUrl: { type: String, default: '' },
      agencyName: { type: String, default: '' },
      searchKeywords: { type: String, default: 'React, Node, AI, Full Stack' },
      enabled: { type: Boolean, default: false }
    },
    linkedin: {
      searchKeywords: { type: String, default: 'AI Automation Founder' },
      companyPageUrl: { type: String, default: '' },
      enabled: { type: Boolean, default: false }
    },
    sources: {
      freelancerEnabled: { type: Boolean, default: true },
      peopleperhourEnabled: { type: Boolean, default: true },
      hnEnabled: { type: Boolean, default: true },
      remotiveEnabled: { type: Boolean, default: false },
      remoteokEnabled: { type: Boolean, default: false }
    },
    rssFeeds: [
      {
        id: { type: String, required: true },
        name: { type: String, required: true },
        platform: { type: String, required: true },
        url: { type: String, required: true },
        enabled: { type: Boolean, default: true },
        lastFetchedAt: { type: Date }
      }
    ],
    leadFinderSchedule: {
      type: String,
      default: '0 8 * * *'
    },
    cooldownSchedule: {
      type: String,
      default: '0 9 * * *'
    },
    isLeadFinderRunning: {
      type: Boolean,
      default: false
    },
    isCooldownTrackerRunning: {
      type: Boolean,
      default: false
    }
  },
  { timestamps: true }
);

export const IntegrationConfig = mongoose.model('IntegrationConfig', integrationConfigSchema);
