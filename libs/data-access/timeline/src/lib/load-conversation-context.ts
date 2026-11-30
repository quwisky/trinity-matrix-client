/**
 * The context window's controller, loaded with the view that shows it rather than at startup.
 * Construct it in that view's injection context: the view's destruction closes the window.
 */
export const loadConversationContext = () =>
  import('./conversation-context.controller').then(
    (module) => module.ConversationContextController,
  );
