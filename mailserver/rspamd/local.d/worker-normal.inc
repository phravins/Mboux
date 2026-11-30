# The proxy scans messages itself, so the normal worker only listens inside the container.
bind_socket = "127.0.0.1:11333";
