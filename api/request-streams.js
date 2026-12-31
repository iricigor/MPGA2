const arrivalLimit = 30_000;

/**
 * Azure announces each call first and forwards the request itself afterwards. If the browser goes away in between, the library waits
 * for the request until the function's time is over. Until then the call takes the place of others on its server, and at the end Azure
 * restarts the whole process. So such a call fails here much sooner. https://github.com/Azure/azure-functions-nodejs-library/issues/490
 */
function limitWaiting(model, limit = arrivalLimit) {
  if (typeof model?.getInvocationModel !== "function") return;
  const create = model.getInvocationModel.bind(model);
  model.getInvocationModel = async (call) => {
    const invocation = await create(call);
    const getArguments = invocation.getArguments.bind(invocation);
    invocation.getArguments = () => {
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("The request didn't arrive. The browser probably went away.")), limit);
      });
      return Promise.race([getArguments(), late]).finally(() => clearTimeout(timer));
    };
    return invocation;
  };
}

/**
 * Starts a function as soon as a request arrives, and not only after its whole body did. So the sign-in token of a photo is checked
 * while it is valid, even if sending the photo takes longer than the token lives. Call this before any function is registered.
 */
function streamRequests(app) {
  app.setup({ enableHttpStream: true });
  // The library sets its model with the first function, so it is there only when the app starts.
  app.hook.appStart(() => limitWaiting(require("@azure/functions-core").getProgrammingModel?.()));
}

module.exports = { streamRequests };
