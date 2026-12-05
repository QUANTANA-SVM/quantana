#include <netinet/in.h>
#include <sys/socket.h>

static int bridge_service_port(in_port_t port) {
    const in_port_t host_port = ntohs(port);
    return host_port == 38999 || host_port == 39000 || host_port == 39900;
}

static int bind_to_loopback(int socket, const struct sockaddr *address, socklen_t length) {
    if (address && length == sizeof(struct sockaddr_in) && address->sa_family == AF_INET) {
        struct sockaddr_in local = *(const struct sockaddr_in *)address;
        if (bridge_service_port(local.sin_port) && local.sin_addr.s_addr == htonl(INADDR_ANY)) {
            local.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            return bind(socket, (const struct sockaddr *)&local, length);
        }
    }
    if (address && length == sizeof(struct sockaddr_in6) && address->sa_family == AF_INET6) {
        struct sockaddr_in6 local = *(const struct sockaddr_in6 *)address;
        if (bridge_service_port(local.sin6_port) && IN6_IS_ADDR_UNSPECIFIED(&local.sin6_addr)) {
            local.sin6_addr = in6addr_loopback;
            return bind(socket, (const struct sockaddr *)&local, length);
        }
    }
    return bind(socket, address, length);
}

/* The upstream macOS test validator binds RPC and faucet to wildcard addresses.
 * Restrict those sockets within the launched local test process. */
__attribute__((used, section("__DATA,__interpose")))
static const struct { int (*replacement)(int, const struct sockaddr *, socklen_t);
                      int (*original)(int, const struct sockaddr *, socklen_t); }
loopback_bind = { bind_to_loopback, bind };
