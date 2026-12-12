interface PagesEnv {
  API: Fetcher;
}

export const onRequest: PagesFunction<PagesEnv> = async (context) => {
  return context.env.API.fetch(context.request);
};
