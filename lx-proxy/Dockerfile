FROM python:3.12-alpine

# ffmpeg handles the AES-128 HLS that Lavaplayer cannot decrypt
RUN apk add --no-cache ffmpeg curl

WORKDIR /app

COPY server.py .

EXPOSE 4568

CMD ["python3", "server.py"]
