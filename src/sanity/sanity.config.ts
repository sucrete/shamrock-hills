import { schemaTypes } from '@/sanity/schemaTypes';
import { defineConfig, isDev } from 'sanity';
import { structureTool } from 'sanity/structure';
import { visionTool } from '@sanity/vision';
import { media } from 'sanity-plugin-media';

import { deskStructure } from './deskStructure';
import { emailMarketingTool } from './tools/EmailMarketingTool';

import './custom.css';

export default defineConfig({
  name: 'default',
  title: 'Shamrock Hills Golf Club',
  basePath: '/studio',

  projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID!,
  dataset: process.env.NEXT_PUBLIC_SANITY_DATASET || 'production',

  plugins: isDev
    ? [
        structureTool({
          title: 'Website',
          structure: deskStructure,
        }),
        media(),
        visionTool(),
      ]
    : [
        structureTool({
          title: 'Website',
          structure: deskStructure,
        }),
        media(),
      ],

  // Token login so custom tools can read the user's token via useClient().config().token
  // (the Email Marketing tool sends it to /api/cm-session for verification).
  auth: {
    loginMethod: 'token',
  },

  // Header order: Content first, Email Marketing right after it. Drop the built-in
  // "releases" tool (shown as "Releases" or, with releases disabled, "Scheduled Drafts").
  tools: (prev) => {
    const tools = prev.filter((t) => t.name !== 'releases');
    const contentIndex = tools.findIndex((t) => t.name === 'structure');
    tools.splice(contentIndex + 1, 0, emailMarketingTool);
    return tools;
  },

  releases: {
    enabled: false,
  },
  tasks: {
    enabled: false,
  },
  scheduledPublishing: {
    enabled: false,
  },
  document: {
    comments: {
      enabled: false,
    },
  },
  schema: {
    types: schemaTypes,
  },
});
