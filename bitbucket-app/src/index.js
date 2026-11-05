// Spike 04 merge check: always reports "not ready" and logs the shape of the
// event, so we can see what Bitbucket passes and how a failing check looks on
// a Free workspace (where checks can only warn).
export const run = (event) => {
  console.log(JSON.stringify({
    event: 'merge-check',
    trigger: event?.trigger,
    keys: Object.keys(event ?? {}),
    pullrequest: {
      id: event?.pullrequest?.id,
      source: event?.pullrequest?.source?.branch?.name,
      destination: event?.pullrequest?.destination?.branch?.name,
    },
  }));
  return {
    success: false,
    message: `Lessonlock: CHECKS_OPEN. Pull request #${event?.pullrequest?.id} has no Lessonlock clearance yet.`,
  };
};
