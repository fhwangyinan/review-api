FROM dart:3.14.2 AS build
WORKDIR /app

COPY pubspec.yaml ./
RUN dart pub get
COPY bin/ ./bin/
COPY lib/ ./lib/
RUN dart compile exe bin/review_api.dart -o /app/review_api

FROM scratch
COPY --from=build /runtime/ /
WORKDIR /app
COPY --from=build /app/review_api /app/review_api

ENV PORT=8383 \
    WYY_API_BASE_URL=http://127.0.0.1:3000 \
    API_USERNAME="" \
    API_PASSWORD=""
EXPOSE 8383
ENTRYPOINT ["/app/review_api"]
