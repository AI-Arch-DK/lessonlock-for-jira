// The body of every comment Lessonlock adds to a work item (the reason of an
// override or a send-back, a request for app access, the expiry notice). In a
// Jira Service Management project a comment added through the REST API is
// public unless it says otherwise, so a customer would read it on the portal
// (seen on the development site, 2026-11-09). Each comment carries the
// service desk's own property that makes it internal; other projects keep it
// as an ordinary entity property and show the comment as before. Pure.
export const INTERNAL_PROPERTY = Object.freeze({ key: 'sd.public.comment', value: Object.freeze({ internal: true }) });

export const commentPayload = (body) => ({ body, properties: [INTERNAL_PROPERTY] });
