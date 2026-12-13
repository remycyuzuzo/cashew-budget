import 'cache.dart';
import 'models.dart';

HostedCache openHostedCache(ServerIdentity identity) =>
    throw UnsupportedError('Hosted Web only');
void forgetHostedCache(ServerIdentity identity) {}
