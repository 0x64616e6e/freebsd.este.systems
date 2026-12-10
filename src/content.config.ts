import { glob } from 'astro/loaders';
import { defineCollection, z } from 'astro:content';

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    standfirst: z.string().optional(),
    label: z.string().default('Article'),
    level: z.enum(['Beginner', 'Intermediate', 'Advanced']).optional(),
    kicker: z.string().optional(),
    number: z.string(),
    published: z.coerce.date(),
    updated: z.coerce.date(),
    readingTime: z.string(),
    author: z.string(),
    tags: z.array(z.string()),
    // Articles written as HTML sections list their own contents.
    toc: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  }),
});

export const collections = { articles };
